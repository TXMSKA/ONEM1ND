import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// P20, board frames 8-1 to 8-5 and the Offer of 12-4: the wait for a writer, the offer to install Git in its four states, the line a join
// leaves, the conflict card with a choice per file, and the offer for copies a crash left, in English and Spanish.
const view = () => import('../gui/app/copies-view.mjs');
const actionsOf = root => nodes(root).filter(node => node.tagName === 'BUTTON' && node.attributes['data-action']).map(node => node.attributes['data-action']);
const press = (root, action, nth = 0) => nodes(root).filter(node => node.attributes?.['data-action'] === action)[nth].listeners.click();
const at = '2026-12-02T09:20:00.000Z';
const base = { askId: 'a1', id: 'ask:a1', kind: 'ask', shape: 'offer', offer: 'git', state: 'pending', machine: 'DESKTOP', since: at, folder: 'C:\\plants', result: null };

test('8-1: the wait names the writer, offers "Stop waiting" and says where the writer works', async () => {
  const { renderWriterWait } = await view();
  const live = { kind: 'waiting-on', waitingOn: 'project:plants:builder', folder: 'C:\\plants', at };
  let stopped = 0;
  const en = renderWriterWait(document, live, { language: 'en', onStop: () => { stopped += 1; } });
  assert.match(copy(en), /Waiting for Builder/); assert.match(copy(en), /Stop waiting/); assert.match(copy(en), /Builder is writing in C:\\plants\./);
  assert.deepEqual(actionsOf(en), ['session-stop-waiting']);
  press(en, 'session-stop-waiting');
  assert.equal(stopped, 1);
  const es = renderWriterWait(document, live, { language: 'es' });
  assert.match(copy(es), /Espera a Builder/); assert.match(copy(es), /No esperar/); assert.match(copy(es), /Builder está escribiendo en C:\\plants\./);
  // A folder not named draws no hint.
  assert.doesNotMatch(copy(renderWriterWait(document, { ...live, folder: null }, { language: 'en' })), /is writing in/);
});

test('8-2a: the offer says what Git gives, names the folder, and answers Not now and Install; the phone only reads it', async () => {
  const { renderGitOffer } = await view();
  const answers = [];
  const en = renderGitOffer(document, base, { language: 'en', onAnswer: body => answers.push(body) });
  assert.match(copy(en), /ONEM1ND/); assert.match(copy(en), /Install Git\?/); assert.match(copy(en), /With Git, several agents can write in C:\\plants at once\. Installed with winget\./);
  assert.deepEqual(actionsOf(en), ['git-not-now', 'git-install']);
  press(en, 'git-install'); press(en, 'git-not-now');
  assert.deepEqual(answers, [{ decision: 'install' }, { decision: 'not-now' }]);
  const es = renderGitOffer(document, base, { language: 'es' });
  assert.match(copy(es), /¿Instalar Git\?/); assert.match(copy(es), /Con Git, varios agentes pueden escribir a la vez en C:\\plants\. Se instala con winget\./);
  const phone = renderGitOffer(document, base, { language: 'en', phone: true });
  assert.deepEqual(actionsOf(phone), []); assert.match(copy(phone), /answered on the computer/);
});

test('8-2a: while winget runs the same card stays with both buttons busy', async () => {
  const { renderGitOffer } = await view();
  const card = renderGitOffer(document, { ...base, state: 'installing' }, { language: 'en' });
  assert.match(copy(card), /Install Git\?/);
  const buttons = nodes(card).filter(node => node.tagName === 'BUTTON');
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every(node => node.attributes['aria-busy'] === 'true'));
});

test('8-2b: when Git is installed the card says each agent works in its own copy, with nothing to answer', async () => {
  const { renderGitOffer } = await view();
  const en = renderGitOffer(document, { ...base, state: 'installed', result: { kind: 'installed', version: '2.55.0' } }, { language: 'en' });
  assert.match(copy(en), /Git installed/); assert.match(copy(en), /Each agent now works in its own copy\./); assert.deepEqual(actionsOf(en), []);
  assert.match(copy(renderGitOffer(document, { ...base, state: 'installed' }, { language: 'es' })), /Git instalado[\s\S]*Cada agente trabaja ahora en su copia\./);
});

test('8-2c: a failed install says why, one agent writes at a time, and offers Not now and Retry', async () => {
  const { renderGitOffer } = await view();
  const failed = result => ({ ...base, state: 'failed', result: { kind: 'failed', ...result } });
  const answers = [];
  const net = renderGitOffer(document, failed({ cause: 'network' }), { language: 'en', onAnswer: body => answers.push(body) });
  assert.match(copy(net), /Git was not installed/); assert.match(copy(net), /winget found no network\. One agent writes at a time\./);
  assert.deepEqual(actionsOf(net), ['git-not-now', 'git-retry']);
  press(net, 'git-retry');
  assert.deepEqual(answers, [{ decision: 'retry' }]);
  assert.match(copy(renderGitOffer(document, failed({ cause: 'network' }), { language: 'es' })), /Git no se instaló[\s\S]*winget no encontró red\. Escribe un agente por vez\./);
  assert.match(copy(renderGitOffer(document, failed({ cause: 'no-winget' }), { language: 'en' })), /winget was not found\./);
  assert.match(copy(renderGitOffer(document, failed({ cause: 'rights' }), { language: 'en' })), /refused permission/);
  assert.match(copy(renderGitOffer(document, failed({ cause: 'other', detail: 'The installer hash does not match' }), { language: 'en' })), /winget did not finish: The installer hash does not match\. One agent writes at a time\./);
  assert.match(copy(renderGitOffer(document, failed({ cause: 'other', detail: null }), { language: 'en' })), /winget did not finish\. One agent writes at a time\./);
});

test('8-3: a clean join leaves one line, and a conflict leaves "Not joined" with its count', async () => {
  const { renderJoinLine } = await view();
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'joined', files: 6 }, { language: 'en' })), /^\s*Joined 6 files\s*$/);
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'joined', files: 1 }, { language: 'en' })), /Joined 1 file$/);
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'joined', files: 6 }, { language: 'es' })), /6 archivos unidos/);
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'conflict', conflicts: 1 }, { language: 'en' })), /Not joined: both changed a file/);
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'conflict', conflicts: 12 }, { language: 'en' })), /Not joined: both changed 12 files/);
  assert.match(copy(renderJoinLine(document, { id: 'j', state: 'conflict', conflicts: 12 }, { language: 'es' })), /Sin unir: ambos cambiaron 12 archivos/);
});

const rows = names => names.map(path => ({ path, folderBy: 'project:plants:designer', choice: null, asked: false }));
const conflict = (names, lead = 'project:plants:reviewer') => ({ ...base, shape: 'conflict', source: 'copy', offer: undefined, leadId: lead, rows: rows(names) });

test('8-4a: one file in conflict is one row with the file and three choices; each choice answers that file', async () => {
  const { renderCopyConflict } = await view();
  const answers = [];
  const en = renderCopyConflict(document, conflict(['src/app.js']), { language: 'en', copyName: 'Builder', nameOf: () => 'Designer', onAnswer: body => answers.push(body) });
  assert.match(copy(en), /Conflict/); assert.match(copy(en), /1 file/); assert.match(copy(en), /src\/app\.js/); assert.match(copy(en), /Keep/);
  assert.deepEqual(actionsOf(en), ['copy-keep-copy', 'copy-keep-folder', 'copy-ask-lead']);
  assert.deepEqual(nodes(en).filter(node => node.tagName === 'BUTTON').map(node => copy(node).trim()), ['Builder', 'Designer', 'Ask lead']);
  press(en, 'copy-keep-copy'); press(en, 'copy-keep-folder'); press(en, 'copy-ask-lead');
  assert.deepEqual(answers, [{ decision: 'keep', path: 'src/app.js', side: 'copy' }, { decision: 'keep', path: 'src/app.js', side: 'folder' }, { decision: 'keep', path: 'src/app.js', side: 'lead' }]);
  const es = renderCopyConflict(document, conflict(['src/app.js']), { language: 'es', copyName: 'Desarrollo', nameOf: () => 'Diseño' });
  assert.match(copy(es), /Conflicto/); assert.match(copy(es), /1 archivo/); assert.match(copy(es), /Conservar/); assert.match(copy(es), /Consultar líder/);
});

test('8-4a: a side the person changed themselves is called the folder', async () => {
  const { renderCopyConflict } = await view();
  const card = renderCopyConflict(document, { ...conflict(['src/app.js']), rows: [{ path: 'src/app.js', folderBy: null, choice: null }] }, { language: 'en', copyName: 'Builder' });
  assert.deepEqual(nodes(card).filter(node => node.tagName === 'BUTTON').map(node => copy(node).trim()), ['Builder', 'Folder', 'Ask lead']);
});

test('8-4b: twelve files are twelve rows in a list that scrolls, and a decided row leaves the card', async () => {
  const { renderCopyConflict } = await view();
  const names = Array.from({ length: 12 }, (_, index) => `src/file-${index}.js`);
  const many = renderCopyConflict(document, conflict(names), { language: 'en', copyName: 'Builder' });
  assert.match(copy(many), /12 files/);
  assert.equal(nodes(many).filter(node => node.attributes?.['data-copy-file']).length, 12);
  assert.match(nodes(many).find(node => node.attributes?.['data-copy-rows'])?.className, /scrolls/);
  const few = renderCopyConflict(document, conflict(names.slice(0, 3)), { language: 'en', copyName: 'Builder' });
  assert.doesNotMatch(nodes(few).find(node => node.attributes?.['data-copy-rows'])?.className, /scrolls/);
  // The files already decided are not asked again.
  const some = renderCopyConflict(document, { ...conflict(names.slice(0, 3)), rows: [{ ...rows(['a'])[0], choice: 'copy' }, ...rows(['b', 'c'])] }, { language: 'en', copyName: 'Builder' });
  assert.equal(nodes(some).filter(node => node.attributes?.['data-copy-file']).length, 2);
  assert.match(copy(some), /2 files/);
  assert.equal(nodes(renderCopyConflict(document, conflict(['x']), { language: 'en', phone: true })).filter(node => node.tagName === 'BUTTON' && node.attributes.disabled !== undefined && node.attributes.disabled !== null).length, 3);
});

test('8-5: copies a crash left are listed with their paths and offer Remove and Keep', async () => {
  const { renderCopiesOffer } = await view();
  const copies = [{ id: 'k1', unitId: 'project:plants:builder', name: 'builder-2', path: 'C:\\plants\\.onem1nd\\builder-2' }, { id: 'k2', unitId: 'project:plants:designer', name: 'designer-1', path: 'C:\\plants\\.onem1nd\\designer-1' }];
  const answers = [];
  const two = renderCopiesOffer(document, { ...base, offer: 'copies', copies }, { language: 'en', nameOf: id => id.split(':').at(-1).replace(/^./, letter => letter.toUpperCase()), onAnswer: body => answers.push(body) });
  assert.match(copy(two), /Two copies were left after a crash/); assert.match(copy(two), /Builder copy/); assert.match(copy(two), /C:\\plants\\\.onem1nd\\builder-2/); assert.match(copy(two), /Designer copy/);
  assert.deepEqual(actionsOf(two), ['copies-remove', 'copies-keep']);
  press(two, 'copies-remove'); press(two, 'copies-keep');
  assert.deepEqual(answers, [{ decision: 'remove' }, { decision: 'keep' }]);
  assert.match(copy(renderCopiesOffer(document, { ...base, offer: 'copies', copies }, { language: 'es' })), /Quedaron dos copias tras un cierre inesperado/);
  assert.match(copy(renderCopiesOffer(document, { ...base, offer: 'copies', copies: copies.slice(0, 1) }, { language: 'en' })), /A copy was left after a crash/);
  assert.match(copy(renderCopiesOffer(document, { ...base, offer: 'copies', copies: [...copies, ...copies] }, { language: 'en' })), /4 copies were left after a crash/);
});

// G2 follow-up (Executor): a copy whose folder is gone is the same row, with its line under the name reading the state in place of the path.
test('8-5: a copy whose folder is gone is the same row, "Folder not found" under its name, and the card keeps Remove and Keep (en and es)', async () => {
  const { renderCopiesOffer } = await view();
  const copies = [{ id: 'k1', unitId: 'project:plants:builder', name: 'builder-2', path: 'C:\\plants\\.onem1nd\\builder-2' },
    { id: 'k2', unitId: 'project:plants:designer', name: 'designer-1', path: 'C:\\plants\\.onem1nd\\designer-1', gone: true }];
  const nameOf = id => id.split(':').at(-1).replace(/^./, letter => letter.toUpperCase());
  for (const [language, gone, name] of [['en', 'Folder not found', 'Designer copy'], ['es', 'Carpeta no encontrada', 'Copia de Designer']]) {
    const answers = [];
    const card = renderCopiesOffer(document, { ...base, offer: 'copies', copies }, { language, nameOf, onAnswer: body => answers.push(body) });
    const rows = nodes(card).filter(node => node.attributes?.['data-copy']);
    assert.deepEqual(rows.map(row => row.attributes['data-copy']), ['k1', 'k2']);
    const [there, missing] = rows.map(row => nodes(row).filter(node => String(node.className ?? node.attributes?.class ?? '').split(/\s+/).includes('ask-is')).map(copy));
    assert.deepEqual(there, ['C:\\plants\\.onem1nd\\builder-2'], 'a copy that is there keeps its path');
    assert.deepEqual(missing, [gone]);
    assert.match(copy(rows[1]), new RegExp(name));
    assert.doesNotMatch(copy(rows[1]), /designer-1/, 'the path is not drawn for a gone copy');
    // The same row: the same elements in the same order as the row of a copy that is there.
    const shape = row => nodes(row).map(node => `${node.tagName}.${node.className ?? node.attributes?.class ?? ''}`);
    assert.deepEqual(shape(rows[1]), shape(rows[0]));
    assert.deepEqual(actionsOf(card), ['copies-remove', 'copies-keep']);
    press(card, 'copies-remove');
    assert.deepEqual(answers, [{ decision: 'remove' }]);
  }
});

test('a row and a card say "Waiting for Builder" for the waiting-on state', async () => {
  const { liveRowText } = await import('../gui/app/session-copy.mjs');
  assert.equal(liveRowText({ kind: 'waiting-on', waitingOn: 'project:plants:builder' }, 'en'), 'Waiting for Builder');
  assert.equal(liveRowText({ kind: 'waiting-on', waitingOn: 'project:plants:builder' }, 'es'), 'Espera a Builder');
});
